import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,createRunner,SqliteGammaStore} from "@gamma/runtime";
import {callerStrategies,callerStrategyCertificate,callerStrategyLines,checkedCallerStrategies} from "../../compiler/bin/model/caller-strategy.mjs";
import {callerInput} from "../../compiler/bin/model/caller-strategy-inputs.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {requestChecks} from "../../compiler/bin/model/event-admission.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {liveWork} from "../../compiler/bin/model/live-work.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"..",name+".gamma"),"utf8");
const depot=read("depot/packet/baseline"), loan=read("auto-holdout/museum/loan"), library=read("exp6-first-use/library/main");
const notice=`module Notice version 1
external Display { emit print(key: String, ok: Bool) }
event { Finish }
states v1 { Waiting terminal Done }
machine Notice(token: String) uses Display {
  init() => enter Waiting
  state Waiting {
    on Finish => {
      emit Display.print(token, true)
      enter Done
    }
  }
}`;
const archive=x=>JSON.parse(JSON.stringify(x));
const triple=["sat","unsat","sat"];

async function inspect(t,source,status="proved") {
  const {file,dir}=fixture(t,source);
  const p=await enforcedProgram(gamma,file), {digest}=p.info, {machine}=await enforcedProgram(gamma,file,p);
  const work=liveWork(gamma,p);
  assert.equal(work.coverage,"caller");
  const r=archive(await callerStrategies(gamma,file,digest,work,dir));
  assert.equal(r.status,status,r.error??r.reason);
  const rebuild=claim=>{
    const plan=inductionPlan(gamma,file,digest), events=inductionPlan(gamma,file,digest,{events:true});
    return callerStrategyCertificate(p,plan,events,()=>requestChecks(gamma,file,events,{allRequests:true}),claim);
  };
  if (status==="proved") {
    assert.equal(checkedCallerStrategies(r,digest),r);
    const {proof}=r, script=readFileSync(join(dir,proof.file),"utf8");
    assert.equal(hash(script),proof.digest);
    assert.deepEqual(rebuild(r),{script,expected:proof.expected});
    const answers=execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,proof.expected);
  } else assert.equal(checkedCallerStrategies(r,digest),undefined);
  return {r,machine,dir,digest,rebuild};
}

const open=(dir,nowMs=()=>0,bootId="one")=>new SqliteGammaStore({dbPath:join(dir,"case.db"),bootId,nowMs});
const count=(revision,badge,units)=>({kind:"Counted",payload:{revision,badge,units}});

test("one caller can always leave even when the destination depends on startup data",async t=>{
  const {r}=await inspect(t,`module Gate version 1
event { Inspect }
states v1 { Waiting terminal Accept terminal Reject }
machine Gate(pass: Bool) {
  init() => enter Waiting
  state Waiting {
    on Inspect => if pass { enter Accept } else { enter Reject }
  }
}`);
  const [{rule,example}]=r.rows;
  assert.equal(rule.effect.kind,"choice");
  assert.deepEqual(rule.effect.options.map(o=>[o.index,o.effect.to]),[[0,"Accept"],[1,"Reject"]]);
  assert.deepEqual([example,...example.additional].map(e=>[e.before.context.pass,e.after.tag]),[[true,"Accept"],[false,"Reject"]]);
  assert.deepEqual(r.proof.expected,["unsat","sat","unsat",...triple,...triple]);
});

test("one fresh tally works with either or both candidate badges occupied",async t=>{
  const {r,machine,dir,digest,rebuild}=await inspect(t,depot);
  const {rule,example}=r.rows.find(row=>row.rule.state==="Recount");
  const text=callerStrategyLines(r,digest).join("\n");
  assert.match(text,/input\.badge = first of "sample-1", "sample-2", "sample-3" different from saved.first.badge and saved.second.badge if present/);
  assert.match(text,/differ by more than 3, the result is terminal Manual\. Otherwise it is Filing with Register.file queued/);
  assert.match(text,/test inputs/);
  assert.doesNotMatch(callerStrategyLines(r,digest,true).join(" "),/sample-1/);
  const wrong=archive(r);
  wrong.rows.find(row=>row.rule.state==="Recount").rule.effect.difference.moreThan=4;
  assert.deepEqual(callerStrategyLines(wrong,digest),[]);
  assert.deepEqual(rule.facts,[{left:"saved.first.units",right:"saved.stock.expected"}]);
  assert.deepEqual(rule.effect.difference,{...rule.facts[0],moreThan:3,index:5});
  assert.deepEqual(rule.effect.options.map(o=>[o.index,o.effect.to]),[[5,"Manual"],[6,"Filing"]]);
  assert.deepEqual(r.proof.expected,["unsat",...triple,"unsat","sat","unsat",...triple,...triple]);
  assert.deepEqual([example,...example.additional].map(x=>[x.after.tag,x.commands.map(c=>c.kind)]),
    [["Manual",[]],["Filing",["Register.file"]]]);
  const revision=Number.MAX_SAFE_INTEGER;
  let db=open(dir);
  try {
    const cases=[
      [10,9,"sample-1",null,"sample-2","Filing"],
      [10,9,"sample-1","sample-2","sample-3","Filing"],
      [10,7,"sample-2","sample-1","sample-3","Filing"],
      [10,6,"sample-2","sample-3","sample-1","Manual"],
      [0,1000000,"other","sample-1","sample-2","Manual"],
    ];
    for (const [i,[expected,units,badge,other]] of cases.entries()) {
      const id="stock-"+i;
      db.createInstance(machine,id,{bin:"A",opening:{revision,expected}});
      assert.equal(db.dispatchEvent(machine,id,count(revision,badge,units)).state.tag,"Recount");
      if (other) assert.equal(db.dispatchEvent(machine,id,count(revision,other,1)).state.value.second.tag,"Some");
    }
    db.close();
    db=open(dir,()=>1,"two");
    for (const [i,[expected,units,badge,,free,to]] of cases.entries()) {
      const id="stock-"+i, before={state:db.getState(id).state,context:db.getContext(id)};
      const {event}=callerInput(rule,before,1);
      assert.deepEqual(event,count(revision,free,units));
      assert.equal(db.dispatchEvent(machine,id,event).state.tag,to);
      const pending=db.db.prepare("SELECT * FROM outbox WHERE instance_id=? AND status='Pending'").all(id);
      if (to==="Manual") assert.deepEqual(pending,[]);
      else {
        assert.equal(pending.length,1);
        assert.equal(pending[0].kind,"Register.file");
        assert.deepEqual(JSON.parse(pending[0].payload_json),
          {bin:"A",revision,expected,counted:units,witness:badge,confirmer:free});
      }
    }
  } finally { db.close(); }
  for (const alter of [x=>x.rule.facts.pop(),x=>x.rule.values[0].avoid.pop(),x=>x.example.additional.pop()]) {
    const bad=archive(r);
    alter(bad.rows[1]);
    assert.equal(checkedCallerStrategies(bad,digest),undefined);
    assert.throws(()=>rebuild(bad));
  }
  const changed=archive(r);
  changed.rows[1].rule.effect.difference.moreThan=4;
  assert.throws(()=>rebuild(changed),/disagree/);
});

test("a newly possible equality needs a third replay, even with both old outcomes intact",async t=>{
  const changed=depot.replace("c.units == stock.expected",'c.units == stock.expected && c.badge == "permit"');
  const {r,rebuild}=await inspect(t,changed);
  const {rule,example}=r.rows[1];
  assert.deepEqual(rule.facts,[]);
  assert.equal(rule.effect.difference,undefined);
  assert.deepEqual([example,...example.additional].map(e=>e.after.tag),["Balanced","Manual","Filing"]);
  assert.deepEqual(r.proof.expected,["unsat",...triple,"sat","unsat",...triple,...triple,...triple]);
  const missing=archive(r);
  missing.rows[1].rule.effect.options.pop();
  missing.rows[1].example.additional.pop();
  assert.throws(()=>rebuild(missing),/disagree/);
});

test("a denied write defeats the policy even when Manual still commits",async t=>{
  const source=depot+"\ncontract { enforce mismatch on Register.file(place,ver,expected,actual,first,other) => actual == expected }";
  const {r,machine,dir}=await inspect(t,source,"open");
  assert.deepEqual(r.missing,["Recount"]);
  const db=open(dir);
  try {
    for (const expected of [1,4]) {
      const id="case"+expected;
      db.createInstance(machine,id,{bin:"test",opening:{revision:1,expected}});
      db.dispatchEvent(machine,id,count(1,"one",0));
      const send=()=>db.dispatchEvent(machine,id,count(1,"two",0));
      if (expected===4) assert.equal(send().state.tag,"Manual");
      else {
        const before=db.getState(id);
        assert.throws(send,ContractError);
        assert.deepEqual(db.getState(id),before);
      }
    }
    assert.deepEqual(db.db.prepare("SELECT * FROM outbox").all(),[]);
  } finally { db.close(); }
  const other=await inspect(t,source.replace("actual == expected","actual != expected").replaceAll(" + 3"," + 8"));
  assert.equal(other.r.rows[1].rule.effect.difference.moreThan,8);
});

test("Museum keeps notification delivery separate from the timer commit and later lookup",async t=>{
  const {r,machine,dir,rebuild}=await inspect(t,loan);
  assert.match(callerStrategyLines(r,r.digest).join(" "),/Desk.remind can fail after commit/);
  assert.deepEqual(r.notifications,[{operation:"Desk.remind",fields:{accession:"String",recipient:"String"}}]);
  const away=r.rows.find(x=>x.rule.state==="Away");
  const delay=14*86400000;
  assert.deepEqual(away.example.notifications.map(c=>[c.event,c.atMs,c.kind]),[["Reminder",delay,"Desk.remind"]]);
  assert.equal(away.example.commands[0].kind,"Lab.lookup");
  assert.equal(r.rows.find(x=>x.rule.state==="Cleared").rule.clock.max,Number.MAX_SAFE_INTEGER-delay);
  const lost=archive(r);
  delete lost.notifications;
  assert.throws(()=>rebuild(lost),/notification/);
  let now=101, notified;
  const db=open(dir,()=>now);
  const runner=createRunner(machine,db,{execSend:assert.fail,execEmit(cmd) {
    assert.ok(!db.db.isTransaction);
    notified=cmd;
    throw Error("notify failed");
  }});
  try {
    runner.create("s",{accession:"42",lender:"lender",borrower:"borrower"});
    runner.dispatch("s",{kind:"Decision",payload:{curator:true,conservator:true}});
    runner.dispatch("s",{kind:"HandedOver"});
    now+=delay;
    await assert.rejects(runner.pump("s"),/notify failed/);
    assert.deepEqual(notified,{kind:"Desk.remind",payload:{accession:"42",recipient:"borrower"}});
    assert.equal(db.db.prepare("SELECT status FROM timers").get().status,"Fired");
    assert.equal(runner.wake("s").kind,"Blocked");
    assert.equal(runner.dispatch("s",{kind:"CheckedIn",payload:{receipt:"Q"}}).state.tag,"Inspecting");
    const row=db.db.prepare("SELECT * FROM outbox").get();
    assert.equal(row.status,"Pending");
    assert.deepEqual(JSON.parse(row.payload_json),{accession:"42",receipt:"Q"});
  } finally { db.close(); }
  await inspect(t,loan+"\ncontract { enforce stop on Desk.remind(card,recipient) => false }","unverified");
  await inspect(t,loan.replace("type Humidity",'type Person = String where self != ""\ntype Humidity')
    .replace("recipient: String","recipient: Person"),"unverified");
});

test("a callback can fail after the caller transaction has irreversibly committed",async t=>{
  const {r,machine,dir}=await inspect(t,notice);
  assert.equal(r.rows[0].example.notifications[0].kind,"Display.print");
  let db=open(dir);
  try {
    const runner=createRunner(machine,db,{execSend:assert.fail,execEmit(){throw Error("display failed");}});
    runner.create("s",{token:"t"});
    assert.throws(()=>runner.dispatch("s",{kind:"Finish"}),/display failed/);
    db.close();
    db=open(dir,()=>2,"two");
    assert.equal(db.getState("s").state.tag,"Done");
    assert.deepEqual(db.db.prepare("SELECT * FROM outbox").all(),[]);
  } finally { db.close(); }
  await inspect(t,notice.replace("print(token, true)",'print(token + "!", true)'),"open");
});

test("every Lending reaction stays inside the group until a rare alternative is added",async t=>{
  const {r,rebuild}=await inspect(t,library);
  assert.match(callerStrategyLines(r,r.digest,true).join(" "),/Available or Held or Issued/);
  assert.match(callerStrategyLines(r,r.digest).join(" "),/no series of caller inputs/);
  assert.deepEqual(r.closed.tags,["Available","Held","Issued"]);
  assert.equal(r.closed.reactions.length,9);
  assert.ok(r.closed.reactions.every(h=>h.exits.every(e=>!e.work && r.closed.tags.includes(e.to))));
  const incomplete=archive(r);
  incomplete.closed.reactions.pop();
  assert.throws(()=>rebuild(incomplete),/closure/);
  const changed=library.replace("Issued(Loan)","Issued(Loan)\n  terminal Retired")
    .replace('on Hold(e) => { stay Held(loan with { error: "This book already has a hold." }) }',
      'on Hold(e) => if loan.patron == "Z" && e.patron == "Z" { enter Retired } else { stay Held(loan) }')
    .replace('view v1 -> Reply {','view v1 -> Reply {\n  Retired => Reply { status: "retired", error: "" }');
  const other=await inspect(t,changed);
  assert.deepEqual(other.r.rows.map(x=>x.rule.event),r.rows.map(x=>x.rule.event));
  assert.equal(other.r.closed,undefined);
  const db=open(other.dir);
  try {
    db.createInstance(other.machine,"s",{});
    const hold=()=>db.dispatchEvent(other.machine,"s",{kind:"Hold",payload:{patron:"Z"}}).state.tag;
    assert.equal(hold(),"Held");
    assert.equal(hold(),"Retired");
  } finally { db.close(); }
});

test("the host cannot drop a callback or change only the second caller alternative",async t=>{
  const proto=SqliteGammaStore.prototype;
  const emit=proto.emitAfterCommit, dispatch=proto.dispatchEvent;
  try {
    proto.emitAfterCommit=()=>{};
    await inspect(t,notice,"disagreement");
    proto.emitAfterCommit=emit;
    proto.dispatchEvent=function(...args) {
      const result=dispatch.apply(this,args);
      this.db.prepare("UPDATE outbox SET timeout_ms=1 WHERE kind='Register.file'").run();
      return result;
    };
    await inspect(t,depot,"disagreement");
  } finally { proto.emitAfterCommit=emit; proto.dispatchEvent=dispatch; }
});

test("a scheduling delay between policy queries still leaves the second alternative to check",async t=>{
  // Advance the apparent wall time between calls. Each solver process
  // keeps its actual timeout and all releases still require a certificate.
  let elapsed=0;
  t.mock.method(performance,"now",()=>elapsed+=6000);
  const {r}=await inspect(t,depot);
  assert.ok(r.rows.some(x=>x.rule.effect.kind==="choice" && x.example.additional?.length));
});
