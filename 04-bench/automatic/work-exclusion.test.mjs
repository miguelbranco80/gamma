// Check each saved source obligation independently, then drive public
// stores. A live request can be Dispatched, and a live timer can remain
// due after a rollback. Neither fact promises a successful next step.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "@gamma/runtime";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {deadlockReplay} from "../../compiler/bin/model/deadlock-replay.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {auditStoredWork,checkedWorkExclusion,workCertificate,workExclusion,workExclusionLines} from "../../compiler/bin/model/work-exclusion.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {parcel} from "./parcel-case.mjs";

const archive=x=>JSON.parse(JSON.stringify(x));
const read=name=>readFileSync(join(import.meta.dirname,name+".gamma"),"utf8");
const checklist=read("../auto-holdout/checklist"),timing=read("timing/safe"),badge=read("../auto-holdout/badge");
const timer=`module Timer version 1
states v1 { Waiting { deadline: Instant } terminal Done }
machine Timer {
  init() => enter Waiting { deadline: now + 3ms }
  state Waiting(s) after 3ms => Alarm {
    on Alarm => if now < s.deadline { stay Waiting(s) } else { enter Done }
  }
}`;
const both=`module Clerk version 1
external Desk { send readonly listen(timeout:Duration) -> Heard | TimedOut }
states v1 { Waiting { deadline:Instant } terminal Done }
machine Clerk uses Desk {
  init() => { send Desk.listen(timeout:1ms) enter Waiting { deadline:now + 3ms } }
  state Waiting(s) after 3ms => Alarm {
    on Desk.listen::Heard => stay Waiting(s)
    on Desk.listen::TimedOut => enter Waiting { deadline:now + 3ms }
    on Alarm => if now < s.deadline { stay Waiting(s) } else { enter Done }
  }
}`;
const choose=`module Choose version 1
event { Pick(Option<String>) }
external Desk {
  send readonly left(label:String,timeout:Duration) -> Done | TimedOut
  send right(timeout:Duration) -> Done | TimedOut | UncertainCrash
}
states v1 { Ready Waiting terminal Done }
machine Choose uses Desk {
  init() => enter Ready
  state Ready {
    on Pick(label) => {
      if let Some(x) = label { send Desk.left(x,timeout:1s) }
      if let None = label { send Desk.right(timeout:1s) }
      enter Waiting
    }
  }
  state Waiting {
    ignore Pick
    on Desk.left::{Done | TimedOut} | Desk.right::{Done | TimedOut | UncertainCrash} => enter Done
  }
}`;
const alarm=choose.replace("event { Pick(Option<String>) }","").replace("machine Choose uses","machine Choose(label:Option<String>) uses")
  .replace("state Ready {","state Ready after 3ms => Pick {").replace("on Pick(label)","on Pick").replace("ignore Pick","");
const refuse=`\ncontract {
  enforce off on Desk.right() => false
  enforce never on Desk.left(x) => false
}`;

async function inspect(t,source,status="proved",tlc=false) {
  const {dir,file}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), {digest}=p.info, {machine}=await enforcedProgram(gamma,file,p);
  const base=liveWork(gamma,p), original=archive(base);
  const plan=inductionPlan(gamma,file,digest);
  const r=archive(await workExclusion(gamma,file,digest,dir,original));
  assert.deepEqual(original,archive(base));
  assert.equal(r.status,status,r.error??r.reason);
  if (tlc) {
    const result=invoke(dir,gamma,["verify",file,"--automatic","--json"]);
    const current=JSON.parse(result.stdout);
    assert.ok(current.diagnostics.some(d=>d.code==="E0807"));
    const replay=await deadlockReplay(gamma,file,current);
    assert.equal(replay.status,"unreplayed");
    assert.equal(replay.pathCheck.status,"excluded");
  }
  if (status!=="proved") assert.equal(checkedWorkExclusion(r,digest),undefined);
  else {
    assert.equal(base.coverage,"open");
    const script=readFileSync(join(dir,r.proof.file),"utf8");
    assert.equal(hash(script),r.proof.digest);
    assert.deepEqual(workCertificate(p,plan,r),{script,expected:r.proof.expected});
    const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,r.proof.expected);
    assert.deepEqual(answers,["sat",...Array(r.batches?.length??r.clocks.length+1).fill("unsat")]);
    assert.equal(checkedWorkExclusion(r,digest),r);
    assert.equal(checkedWorkExclusion(r,"old"),undefined);
    const missing=archive(r);
    delete missing.proof;
    assert.equal(checkedWorkExclusion(missing,digest),undefined);
  }
  return {r,machine,p,plan,dir,file,digest,base};
}

function open(machine,dir,clock,n,execSend=assert.fail) {
  const store=new SqliteGammaStore({dbPath:join(dir,"store.sqlite"),bootId:"boot-"+n,nowMs:()=>clock.now});
  const runner=createRunner(machine,store,{execEmit:assert.fail,execSend});
  return {store,runner,check:r=>auditStoredWork(r,store.db,"a")};
}

test("late is allowed, but no current alarm can be early on any fresh execution",async t=>{
  const {r,dir,machine,p,plan,file,digest,base}=await inspect(t,timer,"proved",true);
  assert.equal(r.coverage,"active");
  assert.equal(r.clocks[0].key,"saved.deadline");
  assert.throws(()=>workCertificate(p,plan,{...r,clocks:[]}),/not preserved/);
  const bad=archive(r);
  bad.clocks[0].routes.pop();
  assert.throws(()=>workCertificate(p,plan,bad),/Missing deadline/);
  assert.equal(checkedWorkExclusion(bad,digest),undefined);
  const clock={now:38}, {store,runner,check}=open(machine,dir,clock,1);
  try {
    runner.create("a",{});
    assert.equal(check(r).timers[0].due,41);
    clock.now=40;
    assert.equal((await runner.pump("a")).timersFired,0);
    clock.now=53102;
    assert.equal((await runner.pump("a")).timersFired,1);
    assert.equal(runner.getState("a").state.tag,"Done");
  } finally { store.close(); }
  const changed=archive(base);
  changed.coverage="active";
  assert.equal((await workExclusion(gamma,file,digest,undefined,changed)).status,"disagreement");
  writeFileSync(file,timer.replace("now <","now <="));
  assert.equal((await workExclusion(gamma,file,digest)).status,"unverified");
});

for (const reply of ["TimedOut","Heard"]) test("the active generation survives reopen after "+reply,async t=>{
  const {r,dir,machine}=await inspect(t,both);
  assert.deepEqual(r.clocks[0].routes.map(x=>x.event),[null,"Desk.listen::Heard","Desk.listen::TimedOut"]);
  const clock={now:70};
  let job=open(machine,dir,clock,1);
  try {
    job.runner.create("a",{});
    const [{attemptId,claimGen}]=job.store.claimPendingOutbox("a",clock.now,machine.protocol.command);
    clock.now++;
    job.runner.dispatch("a",{kind:"Desk.listen::"+reply,attemptId,claimGen});
    const due=reply==="TimedOut"?74:73;
    assert.equal(job.check(r).timers[0].due,due);
    job.store.close();
    job=open(machine,dir,clock,2);
    assert.equal(job.check(r).state.value.deadline,due);
    clock.now=due;
    assert.equal((await job.runner.pump("a")).timersFired,1);
    assert.equal(job.runner.getState("a").state.tag,"Done");
  } finally { job.store.close(); }
});

test("a declared caller and a retained alarm can both face universal refusal",async t=>{
  const caller=await inspect(t,choose+refuse);
  assert.equal(caller.r.coverage,"caller");
  assert.deepEqual(caller.r.callers,[{state:"Ready",callers:["Pick"]}]);
  const clock={now:0}, job=open(caller.machine,caller.dir,clock,1);
  try {
    job.runner.create("a",{});
    for (const payload of [{tag:"None"},{tag:"Some",value:"x"}])
      assert.throws(()=>job.runner.dispatch("a",{kind:"Pick",payload}),ContractError);
    assert.deepEqual(job.check(caller.r).pending,[]);
    assert.equal(job.runner.wake("a").kind,"Blocked");
  } finally { job.store.close(); }
  const a=await inspect(t,alarm+refuse);
  assert.equal(a.r.coverage,"active");
  for (const boot of [1,2]) {
    const s=open(a.machine,a.dir,clock,boot);
    try {
      if (boot===1) s.runner.create("a",{label:{tag:"None"}});
      clock.now+=301;
      await assert.rejects(s.runner.pump("a"),ContractError);
      assert.equal(s.check(a.r).timers[0].due,3);
      assert.equal(s.runner.wake("a").kind,"RunnableNow");
    } finally { s.store.close(); }
  }
});

test("the disjunction needs both alternatives and covers a claimed write across recovery",async t=>{
  const {p,r,plan}=await inspect(t,choose,"proved",true);
  assert.deepEqual(r.rows.filter(x=>x.tag==="Waiting").map(x=>x.live),[["Desk.left"],["Desk.right"]]);
  assert.throws(()=>workCertificate(p,plan,{...r,coverage:"active"}),/Changed coverage/);
  assert.throws(()=>workCertificate(p,plan,{...r,rows:r.rows.slice(0,-1)}),/not preserved/);
  const a=await inspect(t,alarm), clock={now:0};
  let s=open(a.machine,a.dir,clock,1,()=>{throw new Error("offline");});
  try {
    s.runner.create("a",{label:{tag:"None"}});
    clock.now=3;
    await assert.rejects(s.runner.pump("a"),/offline/);
    assert.equal(s.check(a.r).pending[0].kind,"Desk.right");
    assert.equal(s.store.db.prepare("SELECT status FROM outbox").get().status,"Dispatched");
    s.store.close();
    s=open(a.machine,a.dir,clock,2);
    assert.equal(s.check(a.r).pending.length,1);
    assert.equal((await s.runner.pump("a")).abandonedRecovered,1);
    assert.equal(s.runner.getState("a").state.tag,"Done");
  } finally { s.store.close(); }
});

test("every slot order matters and five slots exceed this proof",async t=>{
  const count=(n,limit=n-1)=>`module Count version 1
external Catalog { send readonly check(timeout: Duration) -> Listed | TimedOut }
states v1 { Checking(Nat) terminal Done }
machine Count uses Catalog {
  init() => { ${"send Catalog.check(timeout:1s) ".repeat(n)} enter Checking(0) }
  state Checking(i) {
    on Catalog.check::Listed => if i == ${limit} { enter Done } else { stay Checking(i+1) }
    on Catalog.check::TimedOut => enter Done
  }
}`;
  const {r}=await inspect(t,count(4));
  const orders=r.batches[0].paths.map(path=>path.map(s=>s.slot));
  assert.equal(new Set(orders.map(a=>a.join())).size,24);
  for (const order of orders) assert.deepEqual(order.toSorted(),[0,1,2,3]);
  const {machine,dir}=await inspect(t,count(4,4),"open");
  const job=open(machine,dir,{now:0},1,()=>({tag:"Listed"}));
  try {
    job.runner.create("a",{});
    assert.equal((await job.runner.pump("a")).intentsDispatched,4);
    assert.deepEqual(job.runner.getState("a").state,{tag:"Checking",value:4});
    assert.equal(job.runner.wake("a").kind,"Blocked");
  } finally { job.store.close(); }
  await inspect(t,count(5),"open");
});

for (const [name,source,initial,answer,final] of [
  ["one operation twice",checklist,{pass:"p",permit:"q"},{tag:"Listed"},"Cleared"],
  ["distinct lanes",timing,{heat:"h"},{tag:"Clocked",value:12},"Tie"]
]) test("the second live attempt remains after either order with "+name,async t=>{
  const {machine,p,r,plan,dir}=await inspect(t,source);
  assert.equal(r.coverage,"active");
  assert.deepEqual(r.batches[0].paths.map(path=>path.map(s=>s.slot)),[[0,1],[1,0]]);
  const swapped=archive(r);
  swapped.batches[0].paths.pop();
  assert.equal(checkedWorkExclusion(swapped,r.digest),undefined);
  assert.throws(()=>workCertificate(p,plan,swapped),/Changed batch/);
  for (const first of [0,1]) {
    const path=join(dir,"order"+first+".sqlite");
    const boot=n=>new SqliteGammaStore({dbPath:path,bootId:"n"+n,nowMs:()=>0});
    let store=boot(1);
    try {
      store.createInstance(machine,"a",initial);
      assert.equal(auditStoredWork(r,store.db,"a").pending.length,2);
      const claims=store.claimPendingOutbox("a",0,machine.protocol.command);
      const {kind,attemptId,claimGen}=claims[first];
      const event={kind:kind+"::"+answer.tag,attemptId,claimGen,...answer.value && {payload:answer.value}};
      assert.ok(store.dispatchEvent(machine,"a",event).accepted);
      assert.equal(store.dispatchEvent(machine,"a",event).accepted,false);
      assert.equal(auditStoredWork(r,store.db,"a").pending.length,1);
      store.close();
      store=boot(2);
      const runner=createRunner(machine,store,{execEmit:assert.fail,execSend(q){
        assert.equal(q.attemptId,claims[1-first].attemptId);
        assert.equal(q.claimGen,2);
        return answer;
      }});
      assert.equal((await runner.pump("a")).abandonedRecovered,1);
      assert.equal(runner.getState("a").state.tag,final);
    } finally { store.close(); }
  }
});

test("the original Parcel still has a gap and retaining one label already worked",async t=>{
  await inspect(t,parcel,"open",true);
  const kept=await inspect(t,parcel.replace("left: None, right: s.right","left: s.left, right: s.right"),"existing",true);
  assert.equal(kept.base.coverage,"active");
  const alone=await workExclusion(gamma,kept.file,kept.digest,kept.dir);
  assert.equal(checkedWorkExclusion(archive(alone),kept.digest).method,"liveWork");
  assert.equal(alone.coverage,"active");
  assert.deepEqual(alone.rows,kept.base.rows);
  const script=readFileSync(join(kept.dir,alone.proof.file),"utf8");
  assert.equal(execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim(),"sat\nunsat");
});

test("deferred inputs need another inventory",async t=>{
  const {r}=await inspect(t,choose.replace("ignore Pick","defer Pick"),"unverified");
  assert.match(r.error,/deferred replay/);
});

test("a batch proof alone cannot establish that a guarded start commits",async t=>{
  const {r}=await inspect(t,checklist+"\ncontract { enforce nobody on Catalog.exists(ref) => false }","open");
  assert.match(r.reason,/No unfinished guarded start/);
  assert.equal(r.proof,undefined);
});

for (const [name,src] of [
  ["absent right request",choose.replace("if let None = label { send Desk.right(timeout:1s) }","")],
  ["consumed alarm",timer.replace("now <","now <=")],
  ["later feasible stall",timer.replace("now < s.deadline","now < s.deadline || now == s.deadline + 17ms")],
  ["stay with a later saved date",both.replace("Heard => stay Waiting(s)","Heard => stay Waiting { deadline:now + 5ms }")],
  ["reentry with an early alarm",both.replace("TimedOut => enter Waiting { deadline:now + 3ms }","TimedOut => enter Waiting { deadline:now + 4ms }")],
  ["ignored recovery answer",alarm.replace("Desk.right::{Done | TimedOut | UncertainCrash} => enter Done","Desk.right::{Done | TimedOut} => enter Done\n ignore Desk.right::UncertainCrash")],
  ["forgotten positive answer",checklist.replace("stay Checking(true)","stay Checking(false)")],
  ["cancelled sibling",checklist.replace("stay Checking(true)","enter Checking(true)")],
  ["lost lane",timing.replace("hasLeft: true","hasLeft: false")],
  ["ignored proof",badge.replace("on Press.proof::Ready(text) => { enter Cooling(text) }","ignore Press.proof::Ready")],
  ["spent alarm",badge.replace("send Press.print(order, text, timeout: 4s)\n      enter Printing(text)","stay Cooling(text)")]
]) test("leave open · "+name,async t=>{await inspect(t,src,"open");});

test("a changed raw alarm or deleted batch cannot be certified",async t=>{
  const {file,dir,machine,r,digest}=await inspect(t,timer);
  const s=open(machine,dir,{now:0},1);
  try {
    s.runner.create("a",{});
    s.store.db.prepare("UPDATE timers SET due_at_ms=2").run();
    assert.throws(()=>s.check(r),/exceeds actual deadline/);
  } finally { s.store.close(); }
  const proto=SqliteGammaStore.prototype, original=proto.createInstance;
  let hits=0;
  t.mock.method(proto,"createInstance",function(...args){
    const result=original.apply(this,args);
    hits+=this.db.prepare("UPDATE timers SET status='Cancelled'").run().changes;
    hits+=this.db.prepare("UPDATE outbox SET status='Cancelled'").run().changes;
    return result;
  });
  assert.equal((await workExclusion(gamma,file,digest)).status,"disagreement");
  await inspect(t,checklist,"disagreement");
  assert.equal(hits,3);
});

test("review keeps a rejected model path and supplements a gap without inventing a liveness verdict",t=>{
  for (const source of [timer,checklist]) {
    const {file,dir}=fixture(t,source), out=join(dir,"report");
    const job=spawnSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:120000});
    assert.ifError(job.error);
    assert.equal(job.stderr,"");
    const r=JSON.parse(readFileSync(join(out,"report.json"))),e=r.evidence;
    assert.equal(job.status,source===timer?2:0);
    const proof=checkedWorkExclusion(e.workExclusion,e.currentInduction.digest);
    assert.equal(proof?.coverage,"active",JSON.stringify(e.workExclusion));
    assert.equal(hash(readFileSync(join(out,"current",proof.proof.file))),proof.proof.digest);
    for (const text of [brief(r),job.stdout]) {
      assert.match(text,/Every unfinished fresh commit leaves a timer or request/);
      assert.doesNotMatch(text,/Checking has no proved next step/);
    }
    if (source===timer) {
      assert.equal(e.deadlock.pathCheck.status,"excluded");
      assert.match(job.stdout,/saved.deadline cannot exceed the due time/);
    } else {
      assert.equal(e.currentExecutions.liveWork.coverage,"open");
      assert.match(job.stdout,/No order of replies can empty the batch/);
      assert.match(decisionLines(r).join("\n"),/Its delivery can still fail/);
    }
    e.workExclusion.coverage="caller";
    assert.deepEqual(workExclusionLines(e),[]);
  }
});
