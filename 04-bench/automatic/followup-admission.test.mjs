import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {ContractError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {checkedFollowups,followupAdmission,followupLines} from "../../compiler/bin/model/followup-admission.mjs";
import {guardsAtSource} from "../../compiler/bin/model/guard-at-source.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const meter=`module MeterBridge version 1
event { Change(Int) }
external Meter {
  send readonly read(n: Int, timeout: Duration) -> Value(Int) | Empty | TimedOut
  send readonly store(n: Int, timeout: Duration) -> Recorded | TimedOut
}
states v1 { Reading(Int) Saving terminal Done }
machine MeterBridge(expected: Int) uses Meter {
  init() => { send Meter.read(expected, timeout: 5s) enter Reading(expected) }
  state Reading(old) after 10s => Stop {
    on Change(n) => stay Reading(old)
    on Meter.read::Value(x) => {
      send Meter.store(expected, timeout: 1s) send Meter.store(x, timeout: 3s)
      enter Saving
    }
    on Meter.read::{Empty | TimedOut} | Stop => enter Done
  }
  state Saving {
    ignore Change
    on Meter.store::{Recorded | TimedOut} => enter Done
  }
}
contract {
  enforce echo on Meter.read::Value(n,x) => x == n
  enforce same_value on Meter.store(x) => x == expected
}`;

const bench=file=>readFileSync(join(import.meta.dirname,file),"utf8");
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split("\n");
const json=x=>JSON.parse(JSON.stringify(x));

async function inspect(t,source=meter) {
  const {dir,file}=fixture(t,source);
  if (source.includes("approval.gamma")) writeFileSync(join(dir,"approval.gamma"),bench("../exp2-payout/approval.gamma"));
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
  const digest=hash(raw.source), remote=json(await remoteRules(gamma,file,digest));
  const report=json(await followupAdmission(gamma,file,digest,dir,remote));
  assert.equal(report.status,"analyzed",report.error);
  const rows=checkedFollowups(report,digest);
  assert.equal(rows.length,report.rows.filter(r=>r.status==="proved").length);
  for (const r of rows) {
    const [state,event,line,,,exits]=raw.coverage[r.handler];
    assert.deepEqual([r.state,r.event,r.line],[state,event,line]);
    assert.deepEqual(r.sites.map(s=>[s.index,s.position,s.operation,s.line]),
      exits.flatMap((x,i)=>x[3].map(([operation,,line],j)=>[i,j,operation,line])));
    const text=readFileSync(join(dir,r.proof.file),"utf8");
    assert.equal(hash(text),r.proof.digest);
    assert.deepEqual(solve(text),r.proof.expected);
    assert.deepEqual(solve(text.split("; SQLite exit")[0]),[...(r.fields.length?["sat","unsat"]:[]),
      "unsat",...r.sites.map(()=>"sat"),"unsat"]);
  }
  const {machine:m}=await enforcedProgram(gamma,file);
  return {report,rows,m,remote,digest,file,dir,text:followupLines(report,digest).join("\n")};
}

// Independent inputs, timers, claims and assertions on the real store.
function claimed(m,init,run) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"control",nowMs:()=>73});
  const rows=t=>db.db.prepare("SELECT * FROM "+t+" ORDER BY rowid").all();
  const snapshot=()=>["envelopes","outbox","timers","deferred_inbox","consumed_events","machine_owners"].map(rows);
  try {
    db.createInstance(m,"bridge",init);
    const claims=db.claimPendingOutbox("bridge",73,m.protocol.command);
    const send=event=>db.dispatchEvent(m,"bridge",event);
    const answer=(i,tag,payload)=>{
      const {kind,attemptId,claimGen}=claims[i];
      return send({kind:kind+"::"+tag,attemptId,claimGen,...payload!==undefined && {payload}});
    };
    run({claims,answer,send,snapshot,rows});
  } finally { db.close(); }
}

test("review distinguishes proof from a passing example",t=>{
  for (const admitted of [true,false]) {
    const {dir,file}=fixture(t,admitted?meter:meter.replace("x == n","x == n || x == 713"));
    const full=execFileSync(gamma,["review",file,"--out","audit"],{cwd:dir,encoding:"utf8",timeout:180000});
    const report=JSON.parse(readFileSync(join(dir,"audit/report.json")));
    const e=report.evidence, rows=checkedFollowups(e.followupAdmission,e.currentInduction.digest);
    assert.equal(rows.length,Number(admitted));
    if (admitted) {
      assert.match(full,/After an admitted reply/);
      assert.match(full,/Meter\.store L13 · exit 1, request 2 · same_value/);
    } else {
      assert.doesNotMatch(full,/After an admitted reply/);
      assert.match(full,/Follow-up request checks open · Reading \+ Meter\.read::Value/);
    }
  }
});

test("an admitted echo passes two follow-up guards even with both operation domains open",async t=>{
  const {file,m,rows:[r],report,digest,text}=await inspect(t);
  const prior=await guardsAtSource(gamma,file,{digest,ignoredEnforcements:2});
  assert.deepEqual(prior.checks.map(g=>g.status),["open","open"]);
  assert.deepEqual(r.reply.requests.map(x=>[x.from,x.linked]),[[null,["request.n"]]]);
  assert.deepEqual(r.sites.map(s=>[s.line,s.position]),[[13,0],[13,1]]);
  assert.deepEqual(r.examples[0].commands.map(q=>q.attemptId),[2,3]);
  assert.match(text,/admitted reply/);
  assert.deepEqual(checkedFollowups(report,"old"),[]);
  for (const change of [x=>x.sites.pop(),x=>x.proof.expected.pop(),x=>x.reply.requests.pop(),
    x=>x.examples[0].commands.reverse(),x=>x.examples[0].source.claimGen++]) {
    const stale=structuredClone(report);
    change(stale.rows[0]);
    assert.deepEqual(followupLines(stale,digest),[]);
  }
  claimed(m,{expected:1123},({answer,rows,snapshot})=>{
    const before=snapshot();
    assert.throws(()=>answer(0,"Value",713),e=>e instanceof ContractError && /echo/.test(e.message));
    assert.deepEqual(snapshot(),before);
    assert.equal(answer(0,"Value",1123).state.tag,"Saving");
    assert.deepEqual(rows("outbox").map(q=>[q.kind,q.status,q.timeout_ms,JSON.parse(q.payload_json).n]),
      [["Meter.read","Settled",5000,1123],["Meter.store","Pending",1000,1123],["Meter.store","Pending",3000,1123]]);
  });
});

test("a second origin, relaxed admission or tighter payload invalidates the proof despite passing histories",async t=>{
  const alternate=meter.replace("init() => {",
    "init() => if expected == 713 { send Meter.read(8, timeout: 5s) enter Reading(expected) } else {");
  const refined=meter.replace("event {","type Allowed = Int where self != 713\nevent {").replace("store(n: Int","store(n: Allowed");
  for (const [source,expected,value] of [[alternate,713,8],[meter.replace("x == n","x == n || x == 713"),54,713],[refined,713,713]]) {
    const {m,report,rows,remote}=await inspect(t,source);
    assert.equal(remote.rows.find(r=>r.event==="Meter.read::Value").status,"proved");
    assert.deepEqual(rows,[]);
    assert.match(report.rows[0].reason,/failed payload check or guard/);
    claimed(m,{expected},({answer,snapshot})=>{
      const before=snapshot();
      assert.throws(()=>answer(0,"Value",value),e=>source===refined?e instanceof RefinementError:
        e instanceof ContractError && /same_value/.test(e.message));
      assert.deepEqual(snapshot(),before);
    });
  }
});

test("a sibling without its own guard still has a payload obligation",async t=>{
  const mixed=meter.replace("event {","type Allowed = Int where self != 713\nevent {")
    .replace("  send readonly store","  send readonly log(n: Allowed, timeout: Duration) -> Saved | TimedOut\n  send readonly store")
    .replace("send Meter.store(expected,","send Meter.log(expected,")
    .replace("on Meter.store::{Recorded","on Meter.log::{Saved | TimedOut} | Meter.store::{Recorded");
  const {rows,m}=await inspect(t,mixed);
  assert.deepEqual(rows,[]);
  claimed(m,{expected:713},({answer,snapshot})=>{
    const before=snapshot();
    assert.throws(()=>answer(0,"Value",713),RefinementError);
    assert.deepEqual(snapshot(),before);
  });
  const corrected=await inspect(t,mixed.replace("x == n","x == n && x != 713"));
  assert.deepEqual(corrected.rows[0].sites.map(s=>[s.operation,s.rules.length]),[["Meter.log",0],["Meter.store",1]]);
  claimed(corrected.m,{expected:713},({answer})=>assert.throws(()=>answer(0,"Value",713),/echo/));
});

test("all incoming stays must preserve a saved identifier",async t=>{
  const saved=meter.replace("Meter.store(x, timeout:","Meter.store(old, timeout:");
  const original=await inspect(t,saved);
  assert.deepEqual(original.rows[0].incoming.map(x=>x.event),[null,"Change"]);
  const changed=saved.replace("Change(n) => stay Reading(old)",
    "Change(n) => if n == 713 { stay Reading(n) } else { stay Reading(old) }");
  const {rows,report,m}=await inspect(t,changed);
  assert.deepEqual(rows,[]);
  assert.match(report.rows[0].reason,/incoming routes/);
  claimed(m,{expected:37},({answer,send,snapshot})=>{
    assert.equal(send({kind:"Change",eventId:"change",payload:713}).state.value,713);
    const before=snapshot();
    assert.throws(()=>answer(0,"Value",37),/same_value/);
    assert.deepEqual(snapshot(),before);
  });
});

test("unattainable replies and unsupported projections earn no credit",async t=>{
  const unsupported=meter.replace("store(n: Int","store(n: Option<Int>").replace("store(expected,","store(Some(expected),")
    .replace("store(x,","store(Some(x),").replace("x == expected","x == x");
  for (const source of [unsupported,meter.replace("x == n","x != x")]) {
    const {rows,text,report}=await inspect(t,source);
    assert.equal(report.rows[0].status,"open");
    assert.deepEqual(rows,[]);
    assert.equal(text,"");
  }
});

test("payout follow-ups preserve stored joins with either live sibling",async t=>{
  const payout=bench("../exp2-payout/payout.gamma");
  const {m,rows,dir}=await inspect(t,payout);
  assert.deepEqual(rows.map(r=>r.event),["Checks.run_budget::Fail","Checks.run_compliance::Fail"]);
  for (const [i,r] of rows.entries()) {
    assert.equal(r.incoming.length,7);
    const prefix=readFileSync(join(dir,r.proof.file),"utf8").split("; SQLite exit")[0];
    assert.equal(solve(prefix.replaceAll(/^\(assert \(=> \(and \(= \(wordAtom_[^\n]+\n/gm,"")).at(-1),"sat");
    const req="A☕:📦",other=i?"budget":"compliance";
    for (const sibling of [true,false]) claimed(m,{req,amount:13},({answer,rows})=>{
      if (!sibling) answer(1-i,"Pass");
      assert.equal(answer(i,"Fail","reason").state.tag,sibling?"Draining":"Rejected");
      assert.deepEqual(rows("outbox").slice(2).map(q=>[q.kind,JSON.parse(q.payload_json)]),
        sibling?[["Checks.cancel_"+other,{req,checkId:req+":"+other}]]:[]);
    });
  }
});

test("a rare payout guard failure affects only the handler that can issue that cancellation",async t=>{
  const changed=bench("../exp2-payout/payout.gamma").replace('job == req + ":compliance"',
    'job == req + ":compliance" && owner != "rare-☕"');
  const {rows,remote,report,m}=await inspect(t,changed);
  assert.equal(remote.rows.find(r=>r.event==="Checks.run_budget::Fail").status,"proved");
  assert.match(report.rows[0].reason,/failed payload check or guard/);
  assert.deepEqual(rows.map(r=>r.event),["Checks.run_compliance::Fail"]);
  claimed(m,{req:"rare-☕",amount:13},({answer,snapshot})=>{
    const before=snapshot();
    assert.throws(()=>answer(0,"Fail","stop"),/compliance_target/);
    assert.deepEqual(snapshot(),before);
    assert.equal(answer(1,"Fail","stop").state.tag,"Draining");
  });
});

test("the four standalone starter and first-use programs cover ten ordinary guarded reply handlers",async t=>{
  for (const [file,count] of [["../../compiler/starter/main.gamma",1],["../exp6-first-use/files/main.gamma",5],
    ["../exp6-first-use/print/main.gamma",3],["../exp6-first-use/rooms/main.gamma",1]]) {
    const {rows,report}=await inspect(t,bench(file));
    assert.equal(rows.length,count,JSON.stringify(report.rows.map(r=>r.reason)));
    assert.ok(rows.every(x=>!/(Expired|TimedOut|UncertainCrash)$/.test(x.event)));
  }
});

for (const fault of ["event","exchange","decision","omit","payload"]) test("a changed host loses all follow-up credit · "+fault,async t=>{
  const {file}=fixture(t,meter), remote=await remoteRules(gamma,file), {digest}=remote;
  const proto=SqliteGammaStore.prototype,dispatch=proto.dispatchEvent;
  let hits=0;
  t.mock.method(proto,"dispatchEvent",function(m,id,event,...args) {
    if (event.kind!=="Meter.read::Value") return dispatch.call(this,m,id,event,...args);
    hits++;
    const protocol={...m.protocol};
    if (["event","exchange","decision"].includes(fault)) protocol[fault]=()=>{};
    if (fault==="omit") protocol.decision=(v,d,...rest)=>m.protocol.decision(v,{...d,outboxCmds:d.outboxCmds.slice(0,1)},...rest);
    const result=dispatch.call(this,{...m,protocol},id,event,...args);
    if (fault==="payload") this.db.prepare("UPDATE outbox SET payload_json='{}' WHERE attempt_id=3").run();
    return result;
  });
  const result=await followupAdmission(gamma,file,digest,undefined,remote);
  assert.ok(hits>0);
  assert.equal(result.status,"disagreement",result.error);
  assert.match(result.error,fault==="payload"?/SQLite queue/:/validation/);
  assert.deepEqual(checkedFollowups(result,digest),[]);
  assert.deepEqual(followupLines(result,digest),[]);
});
