import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {readSafety} from "../../compiler/bin/model/read-safety.mjs";
import {remoteBranches} from "../../compiler/bin/model/remote-rule-text.mjs";
import {checkedRemoteCoverage,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {countReplies} from "../../compiler/bin/model/reply-coverage.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

// Done is feasible directly and from B. From A, the same Punch sees
// the reply's instant even after arbitrarily many re-entries.
const source=`module Split
version 1
event { Punch(Int) }
external Desk {
  send readonly check(ticket: String, timeout: Duration) -> Pin(Int) | TimedOut
}
states v1 { Pending A(Instant) B(Int) terminal Done(Int) }
machine Split(ticket: String) uses Desk {
  init() => { send Desk.check(ticket, timeout: 2s) enter Pending }
  state Pending {
    defer Punch
    on Desk.check::TimedOut => { send Desk.check(ticket, timeout: 2s) stay Pending }
    on Desk.check::Pin(n) => {
      if n < 0 { enter Done(0) } else {
        if n == 0 { enter A(now + 7s) } else { enter B(n) }
      }
    }
  }
  state A(until) after 7s => End {
    on End => enter Done(1)
    on Punch(pin) => if now >= until { enter Done(1) } else { enter A(until) }
  }
  state B(n) {
    on Punch(pin) => if pin > 0 { enter Done(2) } else { stay B(n) }
  }
}
view v1 -> Int {
  Pending => 11
  A(until) => 12
  B(n) => n
  Done(n) => n
}
`;
const event="Desk.check::Pin";
const reply=r=>r.rows.find(x=>x.event===event);
const solve=input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim().split(/\s+/);
async function inspect(t,text=source) {
  const {file,dir}=fixture(t,text), p=await enforcedProgram(gamma,file);
  const plan=inductionPlan(gamma,file,p.info.digest,{events:true});
  const remote=JSON.parse(JSON.stringify(await remoteRules(gamma,file,plan.digest,dir)));
  assert.ok(checkedRemoteCoverage(remote,plan.digest),remote.error);
  const reads=await readSafety(gamma,file,plan.digest);
  const result=countReplies(plan,p,{remoteRules:remote,readSafety:reads});
  return {dir,p,plan,row:reply(remote),remote,result};
}

// Use a real database and an independent clock. Retry once and close
// while the second read is still pending, with a non-empty inbox.
function run(m,path,n,queue) {
  let now=100;
  const open=bootId=>new SqliteGammaStore({dbPath:path,bootId,nowMs:()=>now});
  let store=open("first");
  const send=e=>store.dispatchEvent(m,"id",e);
  const claim=()=>{
    const requests=store.claimPendingOutbox("id",now,m.protocol.command);
    assert.equal(requests.length,1);
    const [{kind,attemptId,claimGen}]=requests;
    assert.equal(kind,"Desk.check");
    return {attemptId,claimGen};
  };
  const inbox=()=>store.db.prepare("SELECT event_json FROM deferred_inbox ORDER BY seq").all()
    .map(x=>JSON.parse(x.event_json).payload);
  try {
    store.createInstance(m,"id",{ticket:"ticket"});
    const read=claim();
    for (const payload of queue) assert.ok(send({kind:"Punch",payload,eventId:String(++now)}).deferred);
    now=2100;
    assert.ok(send({...read,kind:"Desk.check::TimedOut"}).accepted);
    store.close();
    store=open("next");
    assert.deepEqual(inbox(),queue);
    const retry=claim();
    assert.equal(retry.attemptId,read.attemptId+1);
    now=2150;
    assert.ok(send({...retry,kind:event,payload:n}).accepted);
    store.close();
    store=open("last");
    const alarms=store.db.prepare("SELECT due_at_ms,status FROM timers ORDER BY timer_id").all()
      .map(t=>[t.due_at_ms,t.status]);
    return {state:store.getState("id").state,inbox:inbox(),alarms};
  } finally { store.close(); }
}

test("a replay exclusion belongs only to the reply branch that supplied the saved inputs",async t=>{
  const {dir,row,remote,result,plan,p}=await inspect(t);
  assert.equal(row.status,"proved",row.reason);
  assert.equal(row.commit.status,"proved",row.commit.reason);
  const {steps}=row.fifoExclusions.clock;
  assert.deepEqual(steps.map(s=>[s.rule.state,s.excluded]),[["A",["Done"]],["B",[]]]);
  assert.deepEqual(result.answers.filter(x=>x.event===event).map(x=>x.method),["composed"]);
  const read=result.commits.values.find(x=>x.event===event);
  assert.deepEqual(read.cases.map(c=>c.state),["Done","A","B"]);
  const queue=[-2,0,1,9], actual=n=>run(p.machine,join(dir,"db"+n),n,queue);
  assert.deepEqual(actual(-1),{state:{tag:"Done",value:0},inbox:queue,alarms:[]});
  assert.deepEqual(actual(0),{state:{tag:"A",value:9150},inbox:[],
    alarms:[...queue.map(()=>[9150,"Cancelled"]),[9150,"Active"]]});
  assert.deepEqual(actual(1),{state:{tag:"Done",value:2},inbox:[9],alarms:[]});
  const compact=callers=>remoteBranches(event,row,{compact:true,callers}).join("\n");
  assert.match(compact([]),/Replay from A cannot enter Done/);
  assert.match(compact([]),/B · first Punch to enter Done → commit Done/);
  assert.doesNotMatch(compact([]),/Replay from B cannot enter Done/);
  assert.match(compact([steps[0].rule]),/Apply A \+ Punch/);
  assert.doesNotMatch(compact([{...steps[0].rule,cells:[]}]),/Apply A \+ Punch/);
  assert.match(compact([]),/Punch → enter A · arm End/);

  rerunProof(row,dir,["sat","sat","sat","unsat",...steps.flatMap(()=>["sat","sat","unsat","sat","unsat"])]);
  rerunProof(row.commit,dir,row.commit.proof.expected);
  const clock=(state,name)=>plan.handlers.find(h=>h.from===state && h.event===name).vars.now;
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  const missing="(= "+clock("A","Punch")+" "+clock("Pending",event)+")";
  assert.deepEqual(solve(script.replaceAll(missing,"true")),row.proof.expected.with(8,"sat"));
  const renewal=readFileSync(join(dir,row.commit.proof.file),"utf8");
  const changed=renewal.replace(/\(\+ taken 1\) (\(ite \(= mark .*?held\)) \(\+ taken 1\)\)/,"alarm $1 (+ taken 1))");
  const answers=solve(changed);
  assert.ok(answers.some((a,i)=>a==="sat" && row.commit.proof.expected[i]==="unsat"));

  for (const change of [
    r=>r.fifoExclusions.clock.steps[1].excluded.push("Done"),
    r=>r.fifoExclusions.goals[0].example=0,
    r=>delete r.commit.graph[1].routes[1].renewal,
    r=>r.buffered.find(t=>t.state.tag==="A").batch.alarms.shift(),
    r=>r.buffered.find(t=>t.state.tag==="A").batch.order[1].next.value++,
    r=>r.buffered.find(t=>t.state.value===2).batch.inbox.pop()
  ]) {
    const {evidence,...copy}=structuredClone(remote);
    change(reply(copy));
    assert.equal(checkedRemoteCoverage({...copy,evidence:hash(JSON.stringify(copy))},plan.digest),undefined);
  }
});

test("earlier callers may really reach the shared terminal when the receiver changes",async t=>{
  for (const text of [source.replace("enter A(until)","enter A(now)"),source.replace("now + 7s","now")]) {
    const {dir,row,result,p}=await inspect(t,text);
    assert.equal(row.fifoExclusions,undefined);
    assert.equal(result.answers.find(x=>x.event===event).method,"open");
    assert.deepEqual(run(p.machine,join(dir,"db"),0,[4,5,6]).state,{tag:"Done",value:1});
  }
});

test("losing a retired timer during a same-instant renewal invalidates the reply account",async t=>{
  const {file}=fixture(t,source), proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (args[2].kind===event) changed+=this.db.prepare("DELETE FROM timers WHERE status='Cancelled'").run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.equal(checkedRemoteCoverage(report,report.digest),undefined);
});
