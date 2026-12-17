import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {checkBuffered} from "../../compiler/bin/model/remote-fifo-run.mjs";
import {checkedRemoteCoverage,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const source=`module Gate
version 1
event { Punch(String) }
type Pass { code: String, until: Instant }
type Screen { mode: String, code: String }
external Desk {
  send readonly check(ticket: String, timeout: Duration) -> Pin(String) | TimedOut
  send admit(code: String, timeout: Duration, safe_until: Instant) -> Open | TimedOut | UncertainCrash | Expired
}
states v1 { Checking Active(Pass) Sent(String) terminal Done terminal Gone terminal Invalid }
machine Gate(ticket: String) uses Desk {
  init() => { send Desk.check(ticket, timeout: 2s) enter Checking }
  state Checking {
    defer Punch
    on Desk.check::TimedOut => enter Invalid
    on Desk.check::Pin(code) => {
      if code != "" { enter Active(Pass { code: code, until: now + 7s }) }
      else { enter Invalid }
    }
  }
  state Active(pass) after 7s => End {
    on End => enter Gone
    on Punch(pin) => {
      if now >= pass.until { enter Gone }
      else {
        if pin != pass.code { stay Active(pass) }
        else {
          send Desk.admit(pass.code, timeout: 3s, safe_until: pass.until)
          enter Sent(pin)
        }
      }
    }
  }
  state Sent(code) {
    ignore Punch
    on Desk.admit::Open => enter Done
    on Desk.admit::{TimedOut | UncertainCrash | Expired} => enter Gone
  }
}
view v1 -> Screen {
  Checking => Screen { mode: "pending", code: "" }
  Active(p) => Screen { mode: "type", code: p.code }
  Sent(code) => Screen { mode: "sent", code: code }
  Done | Invalid | Gone => Screen { mode: "closed", code: "" }
}`;
const event="Desk.check::Pin";

async function inspect(t,text=source) {
  const {dir,file}=fixture(t,text), p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{events:true});
  const report=JSON.parse(JSON.stringify(await remoteRules(gamma,file,plan.digest,dir)));
  assert.ok(checkedRemoteCoverage(report,plan.digest),report.error);
  const read=await readSafety(gamma,file,plan.digest);
  const result=countReplies(plan,p,{remoteRules:report,readSafety:read});
  const answers=result.answers.filter(a=>a.event===event);
  return {dir,plan,p,answers,result,row:report.rows.find(r=>r.event===event)};
}

// Claim the request first, enqueue callers at distinct instants, then
// submit the reply. A later input can see a different clock.
function run(m,queue,code="123",later=false) {
  let now=1;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"gate",nowMs:()=>now});
  try {
    db.createInstance(m,"id",{ticket:"ticket"});
    const [{attemptId,claimGen}]=db.claimPendingOutbox("id",now,m.protocol.command);
    const punch=payload=>db.dispatchEvent(m,"id",{kind:"Punch",eventId:String(++now),payload});
    for (const payload of queue) assert.ok(punch(payload).deferred);
    now=75;
    assert.ok(db.dispatchEvent(m,"id",{kind:event,attemptId,claimGen,payload:code}).accepted);
    if (later) { now=7074; punch("123"); }
    const rows=db.db.prepare("SELECT * FROM outbox WHERE status='Pending'").all();
    return {state:db.getState("id").state,held:db.db.prepare("SELECT COUNT(*) n FROM deferred_inbox").get().n,
      alarms:db.db.prepare("SELECT * FROM timers WHERE status='Active'").all().map(a=>a.due_at_ms),
      work:rows.map(q=>[q.kind,JSON.parse(q.payload_json),q.timeout_ms,q.safe_until_ms])};
  } finally { db.close(); }
}

test("every replay uses the reply clock, and only the first matching punch queues work",async t=>{
  const {row,p,answers,result,dir,plan}=await inspect(t), m=p.machine;
  assert.equal(row.status,"proved",row.reason);
  assert.deepEqual(row.fifoExclusions.destinations,["Gone"]);
  assert.equal(row.commit.status,"proved",row.commit.reason);
  assert.deepEqual(answers.map(a=>a.method),["composed","composed"]);
  const commit=result.commits.values.find(v=>v.event===event);
  assert.deepEqual(commit.cases.map(c=>c.state),["Active","Invalid","Sent"]);
  assert.equal(commit.method,"clock");
  assert.deepEqual(run(m,["x","y","z"]),{
    state:{tag:"Active",value:{code:"123",until:7075}},held:0,alarms:[7075],work:[]});
  assert.deepEqual(run(m,["x","y","123","z","123"]),{
    state:{tag:"Sent",value:"123"},held:0,alarms:[],work:[["Desk.admit",{code:"123"},3000,7075]]});
  assert.deepEqual(run(m,["x","y"],""),{state:{tag:"Invalid"},held:2,alarms:[],work:[]});
  assert.deepEqual(run(m,["x"],"123",true).state,{tag:"Gone"});
  rerunProof(row,dir,["sat","sat","unsat","sat","sat","sat","unsat","sat","unsat"]);
  rerunProof(row.commit,dir,row.commit.proof.expected);
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  const clock=name=>plan.handlers.find(h=>h.event===name).vars.now;
  const input=script.replaceAll("(= "+clock("Punch")+" "+clock(event)+")","true");
  const changed=execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
  assert.deepEqual(changed,row.proof.expected.with(-1,"sat"));
  const issued=r=>r.buffered.find(x=>x.state.tag==="Sent");
  for (const edit of [
    r=>r.fifoExclusions.clock.steps.pop(),
    r=>r.fifoExclusions.clock.graph[0].routes.shift(),
    r=>issued(r).outbox.at(-1).safeUntilMs++,
    r=>issued(r).batch.order[1].atMs++,
    r=>r.commit.extended[0].state.value="other"
  ]) {
    const copy=structuredClone(row);
    edit(copy);
    assert.throws(()=>checkBuffered(copy));
  }
});

test("a changed stay or reachable expiry defeats the original exclusion",async t=>{
  for (const text of [source.replace("now + 7s","now"),
    source.replace("stay Active(pass)","stay Active(pass with { code: pin })")]) {
    const {row,p,answers}=await inspect(t,text);
    assert.equal(row.fifoExclusions,undefined);
    assert.ok(answers.every(a=>a.method==="open"));
    assert.equal(run(p.machine,["x","123"]).state.tag,text.includes("code: pin")?"Active":"Gone");
  }
});

test("an altered request cutoff in the buffered transaction invalidates the reply account",async t=>{
  const {file}=fixture(t,source), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (args[2].kind===event) changed+=this.db.prepare(
      "UPDATE outbox SET safe_until_ms=safe_until_ms+1 WHERE kind='Desk.admit'").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(checkedRemoteCoverage(report,report.digest),undefined);
});
