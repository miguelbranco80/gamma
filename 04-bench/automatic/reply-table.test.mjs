// Hold the business answers outside the implementation. Ask only about
// matching replies that commit and successful public reads from those states.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";
import { certifyTable,tableJobs } from "../../compiler/bin/model/reply-table.mjs";
import { decision } from "../../compiler/bin/model/guided-replay.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { tableLines } from "../../compiler/bin/model/reply-table-text.mjs";
import { checkedTables,replayTable,replyTables } from "../../compiler/bin/model/reply-table-run.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(join(import.meta.dirname,"../litter/cleanup.gamma"),"utf8");
const wrong=source.replace("if people == 0","if people <= 1");
const refused=source.replace("enter Call(teams)","enter Sent(teams)");
const requeue=source.replace("UncertainCrash => { enter Unsure(teams)",
  "UncertainCrash => { send Phone.text(captain, site, date, teams, timeout: 5s) enter Texting(teams)");
const solve=script=>execFileSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"}).trim().split(/\s+/);

function build(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-replies-")),file=join(dir,"main.gamma");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file);
  return {dir,file,plan,run:(projection=plan)=>replyTables(gamma,file,plan.digest,projection,dir)};
}

function audit(row,dir) {
  assert.equal(row.status,"proved",row.reason);
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  assert.equal(hash(script),row.proof.digest);
  assert.deepEqual(solve(script),row.proof.expected);
  assert.equal(row.proof.expected.at(-1),"unsat");
  assert(row.proof.expected.slice(0,-1).every(x=>x==="sat"));
  return script;
}

for (const [title,text] of Object.entries({base:source,wrong,refused,requeue}))
  test("all answers to both calls · "+title,async t=>{
    const {run,dir,plan}=build(t,text), r=await run();
    assert.equal(r.status,"analyzed",r.error);
    assert.equal(r.rows.length,2);
    const [desk,phone]=r.rows;
    const script=audit(desk,dir);
    audit(phone,dir);
    const cells=desk.claim.entries[0].cells;
    const b=title==="wrong"?1:0;
    assert.deepEqual(cells.map(c=>[c.lo,c.hi,c.value,c.terminal]),[
      [0,b,"No volunteers",true],[b+1,120,"Choose route",false]
    ]);
    assert.deepEqual(desk.samples.map(s=>[s.trace.at(-1).event.payload,s.shown]),[
      [0,"No volunteers"],...(b ? [[1,"No volunteers"]] : []),
      [b+1,"Choose route"],[120,"Choose route"],[undefined,"Call desk"],[undefined,"Call desk"]
    ]);
    assert.deepEqual(phone.samples.map(s=>[s.trace.at(-1).event.kind.split("::")[1],s.shown,s.reboots.length]),[
      ["Accepted","Text sent",0],["Refused",title==="refused"?"Text sent":"Call captain",0],
      ["TimedOut","Check phone",0],["UncertainCrash",title==="requeue"?"Texting":"Check phone",1]
    ]);
    assert.equal(phone.claim.entries.at(-1).cells[0].terminal,title!=="requeue");
    const json=JSON.parse(JSON.stringify(r));
    assert.equal(checkedTables(json,plan.digest).length,2);
    assert.deepEqual(checkedTables(json,"old"),[]);
    json.rows[0].claim.entries[0].cells[0].hi++;
    json.rows[1].samples[1].shown="Other";
    assert.deepEqual(checkedTables(json,plan.digest),[]);
    // Move a cutoff only in the universal question. All examples remain
    // satisfiable, but Z3 must exhibit an uncovered or ambiguous answer.
    const {vars}=plan.handlers.find(h=>h.event==="Desk.count::SignedUp");
    const at=script.indexOf("; Any uncovered");
    assert(at>0);
    const changed=script.slice(0,at)+script.slice(at).replaceAll("(<= "+vars.input+" "+b+")","(<= "+vars.input+" "+(b+1)+")");
    assert.deepEqual(solve(changed),desk.proof.expected.map(()=>"sat"));
  });

const gate=`module Gate version 1
type Temp = Int where self >= -4 && self <= 8
type Report { air_temp: Temp }
type Alert { stop_sign: String }
type Board { road: Alert }
external Meter {
  send readonly read(city: String, timeout: Duration) -> Value(Report) | Fault | TimedOut
}
states v1 { Waiting terminal Close terminal Caution terminal Open }
machine Gate(city: String) uses Meter {
  init() => { send Meter.read(city, timeout: 1s) enter Waiting }
  state Waiting {
    on Meter.read::Value(x) => {
      if x.air_temp == 0 { enter Caution } else { enter Open }
    }
    on Meter.read::{Fault | TimedOut} => { enter Close }
  }
}
view v1 -> Board {
  Waiting => Board { road: Alert { stop_sign: "Wait" } }
  Close => Board { road: Alert { stop_sign: "Stop" } }
  Caution => Board { road: Alert { stop_sign: "Ice" } }
  Open => Board { road: Alert { stop_sign: "Clear" } }
}`;

test("one exceptional value inside a signed interval, with nested wire fields",async t=>{
  const {run,dir,file}=build(t,gate);
  const r=await run(), [row]=r.rows;
  audit(row,dir);
  assert.deepEqual(row.claim.field,{view:"v1",to:["road","stop_sign"]});
  assert.deepEqual(row.claim.entries[0].cells.map(c=>[c.field,c.lo,c.hi,c.value]),[
    ["input.air_temp",-4,-1,"Clear"],["input.air_temp",0,0,"Ice"],["input.air_temp",1,8,"Clear"]
  ]);
  const p=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"morning",nowMs:()=>7});
  try {
    for (let n=-4;n<=8;n++) {
      const id=String(n);
      store.createInstance(p.machine,id,{city:"Zürich"});
      const [request]=store.claimPendingOutbox(id,7,p.machine.protocol.command);
      const {attemptId,claimGen}=request;
      assert(store.dispatchEvent(p.machine,id,{kind:"Meter.read::Value",payload:{airTemp:n},attemptId,claimGen}).accepted);
      assert.equal(p.views.v1(store.getState(id).state).road.stopSign,n===0?"Ice":"Clear");
    }
  } finally { store.close(); }
});

test("a Boolean answer and a second safe program have different tables",async t=>{
  for (const both of [false,true]) {
    const text=gate.replace("air_temp: Temp","air_temp: Bool")
      .replace("x.air_temp == 0",both ? "!x.air_temp":"x.air_temp");
    const {run,dir}=build(t,text);
    const [row]=(await run()).rows;
    audit(row,dir);
    assert.deepEqual(row.claim.entries[0].cells.map(c=>[c.flag,c.value]),[
      [false,both?"Ice":"Clear"],[true,both?"Clear":"Ice"]
    ]);
  }
});

test("a missing reply or a silent omission of an arm cannot prove a smaller table",async t=>{
  const {file,plan}=build(t,gate);
  const p=await enforcedProgram(gamma,file);
  const [job]=tableJobs(plan,p);
  assert.throws(()=>certifyTable(plan,p,{...job,hs:job.hs.slice(0,-1)}),/reply handler/);
  const altered=structuredClone(job);
  altered.hs[0].routes.pop();
  assert.throws(()=>certifyTable(plan,p,altered),/Incomplete proof/);
  const shifted=structuredClone(job);
  shifted.hs[0].routes[0].when="true";
  assert.throws(()=>certifyTable(plan,p,shifted),/different destinations|Incomplete proof/);
  plan.gaps.push("omitted validation");
  assert.throws(()=>certifyTable(plan,p,job),/Incomplete decisions/);
});

test("deferred replay can change the first answer before the caller reads it",async t=>{
  const {run,plan,dir,file}=build(t,source.replace("ignore Choose","defer Choose"));
  const r=await run(), [desk,phone]=r.rows;
  assert.equal(r.rows.length,2);
  assert.equal(desk.status,"open");
  assert.match(desk.reason,/deferred Choose.*SignedUp.*Choosing/);
  audit(phone,dir);
  assert.deepEqual(checkedTables(r,plan.digest),[phone.claim]);
  assert.deepEqual(phone.samples.map(s=>s.shown),["Text sent","Call captain","Check phone","Check phone"]);

  const {machine:m,views}=await enforcedProgram(gamma,file);
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"early",nowMs:()=>7});
  try {
    store.createInstance(m,"day",{site:"river",date:"June",captain:"Lin"});
    const send=event=>store.dispatchEvent(m,"day",event);
    assert.ok(send({kind:"Choose",payload:{narrow:true}}).deferred);
    const [{attemptId,claimGen}]=store.claimPendingOutbox("day",7,m.protocol.command);
    const {state}=send({kind:"Desk.count::SignedUp",attemptId,claimGen,payload:5});
    assert.deepEqual(views.v1(state),{message:"Texting",teams:3});
    const [call]=store.claimPendingOutbox("day",7,m.protocol.command);
    assert.equal(call.kind,"Phone.text");
    const sent=send({kind:"Phone.text::Accepted",attemptId:call.attemptId,claimGen:call.claimGen});
    assert.deepEqual(views.v1(sent.state),{message:"Text sent",teams:3});
  } finally { store.close(); }
});

test("a second deciding value or launch field can explain an exceptional answer",async t=>{
  for (const fromStart of [false,true]) {
    const source=fromStart ? gate.replace("x.air_temp == 0",'x.air_temp == 0 && city == "Bern"') :
      gate.replace("air_temp: Temp","air_temp: Temp, wet: Bool").replace("x.air_temp == 0","x.air_temp == 0 && x.wet");
    const {run,plan,dir,file}=build(t,source);
    const result=await run();
    const [row]=result.rows;
    audit(row,dir);
    const cells=row.claim.entries[0].cells;
    assert.deepEqual(cells.map(c=>c.value),["Ice","Clear"]);
    assert.deepEqual(cells[1].condition.otherwise,[cells[0].condition.all]);
    const text=tableLines(result,plan.digest).join("\n");
    assert.match(text,/input\.air_temp = 0/);
    assert.match(text,fromStart ? /start\.city = "Bern"/ : /input\.wet=true/);
    const p=await enforcedProgram(gamma,file);
    const store=new SqliteGammaStore({dbPath:":memory:",bootId:"day",nowMs:()=>1});
    try {
      for (const wet of [false,true]) for (let n=-4;n<=8;n++) {
        const id=JSON.stringify([wet,n]);
        store.createInstance(p.machine,id,{city:wet ? "Bern" : "Fribourg"});
        const [{attemptId,claimGen}]=store.claimPendingOutbox(id,1,p.machine.protocol.command);
        const payload=fromStart ? {airTemp:n} : {airTemp:n,wet};
        assert(store.dispatchEvent(p.machine,id,{kind:"Meter.read::Value",payload,attemptId,claimGen}).accepted);
        assert.equal(p.views.v1(store.getState(id).state).road.stopSign,n===0 && wet ? "Ice" : "Clear");
      }
    } finally { store.close(); }
  }
});

test("a computed answer remains outside the literal table",async t=>{
  const {run,plan}=build(t,gate.replace('"Ice"','if true { "Ice" } else { "No" }'));
  const result=await run();
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].status,"open");
  assert.match(result.rows[0].reason,/conditional literal/);
  assert.deepEqual(checkedTables(result,plan.digest),[]);
});

test("a stale display projection and a changed source cannot drive a table",async t=>{
  const {file,plan,run}=build(t,source);
  const changed=structuredClone(plan);
  changed.viewConstants[0].value="Closed";
  const stale=await run(changed);
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/metadata/);
  writeFileSync(file,wrong);
  const other=await run();
  assert.equal(other.status,"unverified");
  assert.match(other.error,/changed/i);
});

test("a changed answer or SQLite queue invalidates the evidence",async t=>{
  const {run,file}=build(t,gate);
  const r=await run(), [row]=r.rows;
  const p=await enforcedProgram(gamma,file), fresh=await enforcedProgram(gamma,file,p);
  const changed={...fresh,views:{v1:()=>({road:{stopSign:"Other"}})}};
  let frame;
  const sample=row.samples[0];
  const path=sample.trace.map(({from,...input})=>{
    const next=decision(p,frame,input);
    frame=next.frame;
    return {input,...next};
  });
  const {event,cells}=row.claim.entries[0];
  const target={event,cell:cells[0],value:cells[0].lo};
  assert.deepEqual(await replayTable(fresh,path,row.claim,target),sample);
  await assert.rejects(replayTable(changed,path,row.claim,target),RequestMismatch);
  const proto=SqliteGammaStore.prototype, create=proto.createInstance;
  t.mock.method(proto,"createInstance",function(...args){
    const result=create.apply(this,args);
    this.db.exec("UPDATE outbox SET payload_json=json_set(payload_json,'$.city','wrong city!')");
    return result;
  });
  const altered=await build(t,gate).run();
  assert.equal(altered.status,"disagreement");
  assert.match(altered.error,/SQLite queue/);
  assert.deepEqual(tableLines(altered,r.digest,true),[]);
});

test("never clip an exceptional answer, merge spaces or reuse the wrong proof",async t=>{
  for (const label of ["W".repeat(180),"watch  for  ice"]) {
    const r=await build(t,gate.replace('"Ice"',JSON.stringify(label))).run();
    assert.equal(r.rows[0].status,"proved");
    assert.deepEqual(tableLines(r,r.digest,true),[]);
    assert.ok(tableLines(r,r.digest).join("\n").includes(JSON.stringify(label)));
    assert.deepEqual(tableLines(r,"old",true),[]);
  }
});

test("the short report retains both threshold outcomes, all phone answers, and a swapped lookup",t=>{
  const {dir,file}=build(t,wrong.replace("Desk.count(site, date, timeout: 5s)","Desk.count(date, site, timeout: 5s)"));
  const out=join(dir,"review");
  const text=execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:90000});
  const {evidence}=JSON.parse(readFileSync(join(out,"report.json")));
  const {replyTables:r}=evidence;
  assert.equal(r.status,"analyzed");
  for (const row of r.rows) audit(row,join(out,"current"));
  const lines=tableLines(r,r.digest,true);
  assert.equal(lines.length,2);
  assert.ok(lines.every(s=>text.includes(s)));
  assert.match(text,/SignedUp 0…1 "No volunteers", 2…120 "Choose route". Missing\/TimedOut "Call desk"/);
  assert.match(text,/Accepted "Text sent". Refused "Call captain". TimedOut\/UncertainCrash "Check phone"/);
  assert.match(text,/site ← date, date ← site/);
  assert.match(text,/reply tables assume commits and successful reads/i);
  assert.match(text,/Phone\.text ≤ 1/);
  assert.ok(text.trimEnd().split("\n").length<=11);
});
